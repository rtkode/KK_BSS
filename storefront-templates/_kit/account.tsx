/** The customer area of a shop: sign in with an emailed code (no password; a new email signs up),
 *  then see your eSIMs and plans, your orders, your details and where to get help, and buy
 *  another plan. Talks to the Store API's /account calls (see the README).
 *
 *  React only, so every template can use it, including ones with their own store code: pass a
 *  `client` that calls the Store API. The markup uses `field` labels like the checkout and
 *  `kk-acc-*` classes; each template styles them. Buttons take the template's own classes. */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";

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
  data_used_mb: number | null;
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
};

export type Account = {
  customer: { email: string; first_name: string | null; last_name: string | null; phone: string | null; name: string;
    marketing_opt_in: boolean; kyc_status: string; since: string | null };
  services: AccountService[];
  orders: AccountOrder[];
  help: { shop_name: string; support_email: string | null };
};

/* ------------------------------------------------------------------ the session */

const memory = new Map<string, string>();
const keyOf = (slug: string) => `kk-account:${slug}`;

function readToken(slug: string): string | null {
  try {
    const v = window.localStorage.getItem(keyOf(slug));
    if (v) return v;
  } catch {
    /* storage blocked (sandboxed page): memory only */
  }
  return memory.get(slug) ?? null;
}

function writeToken(slug: string, token: string | null) {
  if (token) memory.set(slug, token);
  else memory.delete(slug);
  try {
    if (token) window.localStorage.setItem(keyOf(slug), token);
    else window.localStorage.removeItem(keyOf(slug));
  } catch {
    /* storage blocked */
  }
  window.dispatchEvent(new Event("kk-account"));
}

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

/** The signed-in customer's email, to fill in at checkout. */
export function signedInEmail(slug: string): string | null {
  try {
    return window.localStorage.getItem(`${keyOf(slug)}:email`);
  } catch {
    return memory.get(`${slug}:email`) ?? null;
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

export function CustomerArea({ client, onBuy, classes, orderHref }: {
  client: AccountClient;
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
      ? <AccountView account={DEMO} client={client} token={null} classes={classes} onBuy={onBuy} onSignOut={signOut} onChange={() => undefined} orderHref={orderHref} />
      : <SignIn client={client} classes={classes} onDone={() => setDemoIn(true)} />;
  }
  if (!token) return <SignIn client={client} classes={classes} onDone={signedIn} />;
  if (!account) return <div className="kk-acc"><p className="kk-acc-muted">{loading ? "Loading your account…" : "Couldn’t load your account. Please try again."}</p></div>;
  return <AccountView account={account} client={client} token={token} classes={classes} onBuy={onBuy} onSignOut={signOut} onChange={setAccount} orderHref={orderHref} />;
}

/* ------------------------------------------------------------------ sign in */

function SignIn({ client, classes, onDone }: { client: AccountClient; classes: Classes; onDone: (token: string, a: Account) => void }) {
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
      <h2 className="kk-acc-title">{step === "email" ? "Sign in or create an account" : "Check your email"}</h2>
      <p className="kk-acc-muted">
        {step === "email"
          ? "No password needed: we’ll email you a code. See your eSIMs, buy another plan and find your orders."
          : note}
      </p>
      {step === "email" ? (
        <form onSubmit={send}>
          <label className="field"><span>Email address</span>
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </label>
          {error && <p className="kk-acc-error" role="alert">{error}</p>}
          <button className={classes.button} disabled={busy}>{busy ? "Sending…" : "Email me a code"}</button>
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

/* ------------------------------------------------------------------ signed in */

type Tab = "esims" | "orders" | "profile" | "help";

function AccountView({ account, client, token, classes, onBuy, onSignOut, onChange, orderHref }: {
  account: Account; client: AccountClient; token: string | null; classes: Classes;
  onBuy: () => void; onSignOut: () => void; onChange: (a: Account) => void; orderHref?: (o: AccountOrder) => string;
}) {
  const [tab, setTab] = useState<Tab>("esims");
  const c = account.customer;
  const current = account.services.filter((s) => !["expired", "cancelled"].includes(s.status));
  const past = account.services.filter((s) => ["expired", "cancelled"].includes(s.status));
  const tabs: [Tab, string][] = [["esims", "My eSIMs"], ["orders", "Orders"], ["profile", "My details"], ["help", "Help"]];
  return (
    <div className="kk-acc">
      <div className="kk-acc-head">
        <div>
          <h2 className="kk-acc-title">Hello{c.first_name ? `, ${c.first_name}` : ""}</h2>
          <p className="kk-acc-muted">{c.email}</p>
        </div>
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
                <strong>{money(o.total, o.currency)}</strong>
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
          <h3 className="kk-acc-sub">Getting connected</h3>
          <ul>
            <li><b>Install before you travel.</b> Open the eSIM email on another screen and scan the QR code with your phone, while you have Wi-Fi.</li>
            <li><b>Switch it on when you land.</b> Choose the eSIM for mobile data and turn on data roaming for it.</li>
            <li><b>Not connecting?</b> Restart your phone, check data roaming is on, and pick a network by hand in your mobile settings.</li>
            <li><b>Lost the email?</b> Use “Email my eSIM again” on the plan in My eSIMs.</li>
            <li><b>Validity</b> starts when the eSIM first connects, not when you buy it.</li>
          </ul>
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
  const used = s.data_mb && s.data_used_mb != null ? Math.min(100, (s.data_used_mb / s.data_mb) * 100) : null;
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
      {used != null && s.status === "active" && (
        <div className="kk-acc-meter" aria-label={`${fmtData(s.data_used_mb)} of ${fmtData(s.data_mb)} used`}>
          <div style={{ width: `${used}%` }} />
        </div>
      )}
      <dl className="kk-acc-facts">
        <div><dt>Data</dt><dd>{s.data_used_mb != null && s.status === "active" ? `${fmtData(s.data_used_mb)} of ${fmtData(s.data_mb)} used` : fmtData(s.data_mb)}</dd></div>
        {s.service === "full" && <div><dt>Calls / texts</dt><dd>{s.voice_minutes ?? 0} min · {s.sms_count ?? 0} SMS</dd></div>}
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
