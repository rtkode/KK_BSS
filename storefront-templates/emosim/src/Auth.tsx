import { FormEvent, ReactNode, useState } from "react";
import { live, store } from "./store";

function AuthCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="auth-inner">
          <a className="auth-back" href="#/">
            <span aria-hidden="true">←</span> Back to {store.name}
          </a>
          <h1>{title}</h1>
          <p className="auth-subtitle">{subtitle}</p>
          {children}
        </div>
      </section>
    </main>
  );
}

function PasswordField({ label, placeholder, hint }: { label: string; placeholder: string; hint?: string }) {
  const [show, setShow] = useState(false);
  return (
    <label className="auth-field">
      {label}
      <span className="auth-password">
        <input
          required
          type={show ? "text" : "password"}
          placeholder={placeholder}
          minLength={hint ? 8 : undefined}
          autoComplete={hint ? "new-password" : "current-password"}
        />
        <button type="button" onClick={() => setShow((v) => !v)}>
          {show ? "Hide" : "Show"}
        </button>
      </span>
    </label>
  );
}

export function LoginPage() {
  const [done, setDone] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setDone(true);
  };
  return (
    <AuthCard title={`Log in to ${store.name}`} subtitle="Access your plans and prepare for your next trip.">
      <form className="auth-form" onSubmit={submit}>
        <label className="auth-field">
          Email address
          <input required type="email" placeholder="you@example.com" autoComplete="email" />
        </label>
        <PasswordField label="Password" placeholder="Enter your password" />
        <div className="auth-row">
          <label className="auth-check">
            <input type="checkbox" /> Keep me logged in
          </label>
          <a href="#/login">Forgot password?</a>
        </div>
        <button className="auth-submit" type="submit">
          Log in
        </button>
        {done && <p className="auth-status">{live ? "Customer accounts open soon." : "You’re logged in."}</p>}
      </form>
      <p className="auth-switch">
        New to {store.name}? <a href="#/signup">Sign up</a>
      </p>
      <div className="auth-help">
        <b>Need help getting connected?</b>
        <span>
          Visit our <a href="#contact">Help Centre</a> for setup support.
        </span>
      </div>
    </AuthCard>
  );
}

export function SignupPage() {
  const [done, setDone] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setDone(true);
  };
  return (
    <AuthCard title="Create your account" subtitle="Your travel connection, all in one place.">
      <form className="auth-form" onSubmit={submit}>
        <label className="auth-field">
          Full name
          <input required placeholder="Enter your full name" autoComplete="name" />
        </label>
        <label className="auth-field">
          Email address
          <input required type="email" placeholder="you@example.com" autoComplete="email" />
        </label>
        <PasswordField label="Password" placeholder="Create a password" hint="8" />
        <p className="auth-hint">Use at least 8 characters.</p>
        <label className="auth-check">
          <input required type="checkbox" /> I agree to the Terms of Service and Privacy Policy.
        </label>
        <button className="auth-submit" type="submit">
          Create account
        </button>
        {done && (
          <p className="auth-status">
            {live ? "Customer accounts open soon." : "Account created. Next: a quick identity check."}
          </p>
        )}
      </form>
      <p className="auth-switch">
        Already have an account? <a href="#/login">Log in</a>
      </p>
      <div className="auth-help">
        <b>A quick identity check comes next.</b>
        <span>
          Have your passport or National ID ready
          <br />
          for verification before purchasing your eSIM.
        </span>
      </div>
    </AuthCard>
  );
}
