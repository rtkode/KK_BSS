import { FormEvent, useEffect, useState } from "react";
import { AccountPage, useAccountLabel } from "./Auth";
import DestinationSearch from "./DestinationSearch";
import DestinationsPage from "./DestinationsPage";
import CountryPlansPage from "./CountryPlansPage";
import CheckoutPage, { OrderPage, type CheckoutStep } from "./CheckoutPage";
import { OffersLookPreview } from "@kit/offers";
import "@kit/offers.css";
import { formatPrice, offersLook } from "./plans";
import { WalletChip } from "@kit/account";
import { MobileArrival, MobilePlansPage, MobilePlansSection, sellsTravel } from "@kit/mvno";
import "@kit/mvno.css";

/** Back from the payment page with ?order=&key= (and &cancelled=1): open the order page. */
(() => {
  const q = new URLSearchParams(window.location.search);
  const order = q.get("order");
  const key = q.get("key");
  if (!order || !key) return;
  const route = `#/order/${encodeURIComponent(order)}/${encodeURIComponent(key)}${q.get("cancelled") ? "/cancelled" : ""}`;
  try {
    const url = new URL(window.location.href);
    for (const k of ["order", "key", "cancelled"]) url.searchParams.delete(k);
    url.hash = route;
    window.history.replaceState(null, "", url.toString());
  } catch {
    window.location.hash = route; // sandboxed page: the address can't be rewritten
  }
})();
import HeroVisual from "./HeroVisual";
import { ShopLogo } from "./Brand";
import { accountClient, live, setting, store } from "./store";

const A = "assets/";

const icons = {
  dot: "f8c29.svg",
  pin: "4bddb.svg",
  calendar: "23ea1.svg",
  arrow: "e8992.svg",
  globe: "78a98.svg",
  zap: "60be4.svg",
  shield: "47603.svg",
  pinCard: "9677f.svg",
  check: "cdc63.svg",
  arrowUp: "e091d.svg",
  briefcase: "62e43.svg",
  arrowUpBlue: "4b692.svg",
  planeCard: "7e531.svg",
  globeStep: "7f254.svg",
  id: "50c59.svg",
  qr: "23cae.svg",
  signal: "7a7db.svg",
  arrowDark: "be7f3.svg",
  minus: "d0c92.svg",
  plusDark: "79f77.svg",
  mail: "6360b.svg",
  headset: "de672.svg",
  clock: "09eab.svg",
  send: "d4f87.svg",
  clockSmall: "82b69.svg",
};

function Icon({ name, className = "" }: { name: keyof typeof icons; className?: string }) {
  return <img className={className} src={`${A}${icons[name]}`} alt="" aria-hidden="true" />;
}

/** Customer accounts: the shop has them on (the Customers module). */
const accountsOpen = () => !!store.accounts;

/** Text from a setting, with line breaks kept ("Stay Connected\nRoam without limits."). */
function Lines({ text }: { text: string }) {
  const parts = text.split("\n");
  return (
    <>
      {parts.map((line, i) => (
        <span key={i}>
          {line}
          {i < parts.length - 1 && <br />}
        </span>
      ))}
    </>
  );
}

function Header() {
  const accountLabel = useAccountLabel();
  return (
    <header className="topbar">
      <a href="#" aria-label={`${store.name} home`}>
        <ShopLogo />
      </a>
      {accountsOpen() ? (
        <span className="topbar-end">
          <WalletChip client={accountClient} />
          {store.mvno && <a className="topbar-link" href="#/mobile">{store.mvno.title || "Mobile plans"}</a>}
          <a className="login-button" href="#/account">
            {accountLabel}
          </a>
        </span>
      ) : (
        <a className="login-button" href="#/destinations">
          {setting("header_button", "See plans")}
        </a>
      )}
    </header>
  );
}

function Hero() {
  return (
    <section className="hero">
      <div className="shell hero-grid">
        <div className="hero-copy">
          <div className="eyebrow-chip">
            <Icon name="dot" />
            {setting("hero_badge", "eSIM for travellers, tourists & business")}
          </div>
          <h1>
            <Lines text={setting("hero_title", "Stay Connected\nRoam without limits.")} />
          </h1>
          <p className="hero-lead">
            {setting(
              "hero_lead",
              "Instant eSIM data for travellers, tourists, and business teams. Available in 190+ destinations before your plane even lands.",
            )}
          </p>
          <DestinationSearch
            pinIcon={`${A}${icons.pin}`}
            calendarIcon={`${A}${icons.calendar}`}
            arrowIcon={`${A}${icons.arrow}`}
          />
          <div className="trust-row">
            <span>
              <Icon name="globe" />
              {setting("trust_1", "190+ countries")}
            </span>
            <span>
              <Icon name="zap" />
              {setting("trust_2", "Installs in 2 minutes")}
            </span>
            {setting("trust_3", "Secure ID verification") && (
              <span>
                <Icon name="shield" />
                {setting("trust_3", "Secure ID verification")}
              </span>
            )}
          </div>
        </div>
        <HeroVisual />
      </div>
    </section>
  );
}

const audiences = [
  {
    title: "Tourists",
    icon: "pinCard" as const,
    body: "Short trips, zero fuss. Pre-pay, scan and use maps, rides and messaging from the moment you land.",
    bullets: ["1–30 day plans", "Top up in-app", "Keep your number"],
    link: "Explore tourist plans",
    href: "#/destinations",
    theme: "light",
  },
  {
    title: "Business travellers",
    icon: "briefcase" as const,
    body: "Hotspot-ready data, expense-friendly receipts and priority support when deals are on the line.",
    bullets: ["Hotspot & tethering included", "VAT-ready invoices", "Team dashboard"],
    link: "Explore business plans",
    theme: "dark",
  },
  {
    title: "Frequent flyers",
    icon: "planeCard" as const,
    body: "Regional and global plans that follow you across borders, so no more swapping SIMs at every gate.",
    bullets: ["Multi-country coverage", "Auto-renew or pay as you go", "One eSIM, many trips"],
    link: "Explore regional plans",
    theme: "light",
  },
];

function Eyebrow({ children, light = false }: { children: React.ReactNode; light?: boolean }) {
  return (
    <div className={`section-eyebrow ${light ? "light" : ""}`}>
      <i />
      {children}
    </div>
  );
}

function AudienceSection() {
  return (
    <section className="audience section-pad" id="plans">
      <div className="shell">
        <Eyebrow>WHO IT’S FOR</Eyebrow>
        <h2>One SIM for every kind of trip.</h2>
        <div className="audience-grid">
          {audiences.map((card) => (
            <article className={`audience-card ${card.theme}`} key={card.title}>
              <div>
                <span className="card-icon">
                  <Icon name={card.icon} />
                </span>
                <h3>{card.title}</h3>
                <p>{card.body}</p>
                <ul>
                  {card.bullets.map((bullet, i) => (
                    <li key={bullet}>
                      <span className={`bullet bullet-${i}`}>
                        <Icon name="check" />
                      </span>
                      {bullet}
                    </li>
                  ))}
                </ul>
              </div>
              <a href={live ? "#/destinations" : (card.href ?? "#contact")}>
                {card.link}
                <span>
                  <Icon name={card.theme === "dark" ? "arrowUpBlue" : "arrowUp"} />
                </span>
              </a>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

const steps = [
  {
    n: "01",
    title: "Choose a plan",
    body: "Pick a destination, data size and dates. Prices shown in your currency.",
    color: "blue",
    icon: "globeStep" as const,
  },
  {
    n: "02",
    title: "Verify your ID",
    body: "Snap your passport or national ID plus a quick selfie. Approved in minutes.",
    color: "yellow",
    icon: "id" as const,
    badge: "REQUIRED · ONCE",
  },
  {
    n: "03",
    title: "Scan & install",
    body: "Scan the QR code or tap install. Works on any eSIM-ready phone.",
    color: "pink",
    icon: "qr" as const,
  },
  {
    n: "04",
    title: "Land connected",
    body: `Switch on data for your ${store.name} line. That’s it, you’re online.`,
    color: "navy",
    icon: "signal" as const,
  },
];

/** Whether the shop asks for an ID check (eKYC) before an eSIM is sent. */
const idCheck = () => setting("show_id_step", true);

function HowItWorks() {
  return (
    <section className="how section-pad">
      <div className="shell">
        <Eyebrow light>HOW IT WORKS</Eyebrow>
        <h2>From tap to online in {idCheck() ? "four" : "three"} steps.</h2>
        <div className="steps-grid">
          {steps.filter((step) => idCheck() || !step.badge).map((step) => (
            <article className={`step-card ${step.color}`} key={step.n}>
              <div className="step-top">
                <strong>{step.n}</strong>
                {step.badge ? (
                  <b>{step.badge}</b>
                ) : (
                  <span>
                    <Icon name={step.icon} />
                  </span>
                )}
              </div>
              <div className="step-body">
                {step.badge && (
                  <span>
                    <Icon name={step.icon} />
                  </span>
                )}
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

const faqs: [string, string][] = [
  [
    "Why do I need to verify my ID (eKYC)?",
    "Many countries legally require every mobile line to be registered to a real person. We check your passport or national ID plus a quick selfie once, so your eSIM can be activated compliantly and your account stays protected.",
  ],
  [
    "Which documents do you accept?",
    "We accept valid passports and national identity cards from supported countries.",
  ],
  [
    "Is my ID data safe?",
    "Yes. Your information is encrypted and handled securely for identity verification only.",
  ],
  [
    "How do I check if my phone supports eSIM?",
    "Check your device settings for an Add eSIM option, or visit our compatible devices guide.",
  ],
  [
    "How do I install my eSIM on iPhone or Android?",
    `Scan the QR code we send you, then follow the on-screen steps to add your ${store.name} line.`,
  ],
  [
    "My data isn’t working. What should I do?",
    `Make sure your ${store.name} line and data roaming are enabled, then restart your device or contact support.`,
  ],
];

function FAQ() {
  const [open, setOpen] = useState(0);
  return (
    <section className="faq section-pad">
      <div className="shell faq-grid">
        <div className="faq-intro">
          <Eyebrow>FAQS</Eyebrow>
          <h2>
            <Lines text={setting("faq_title", "Questions,\nanswered.")} />
          </h2>
          <p>
            {setting(
              "faq_intro",
              "Can’t find what you need? Our help centre covers setup, top-ups, identity checks and troubleshooting.",
            )}
          </p>
          <a href={setting("help_url", "#contact")} target={setting("help_url", "#").startsWith("http") ? "_blank" : undefined} rel="noreferrer">
            Go to help centre <Icon name="arrowDark" />
          </a>
        </div>
        <div className="accordion">
          {questions().map(([question, answer], index) => {
            const isOpen = open === index;
            return (
              <article className={isOpen ? "open" : ""} key={question}>
                <button
                  type="button"
                  onClick={() => setOpen(isOpen ? -1 : index)}
                  aria-expanded={isOpen}
                >
                  {question}
                  <span>
                    <Icon name={isOpen ? "minus" : "plusDark"} />
                  </span>
                </button>
                {isOpen && <p>{answer}</p>}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** The shop's questions (setting "faq": rows of q and a), else the design's. */
function questions(): [string, string][] {
  const rows = setting<{ q?: string; a?: string }[]>("faq", []);
  const own = rows.filter((r) => r.q && r.a).map((r) => [r.q!, r.a!] as [string, string]);
  return own.length ? own : faqs;
}

function contactEmail() {
  return setting<string>("contact_email", "") || store.support_email || "";
}

function Contact() {
  const [sent, setSent] = useState(false);
  const email = contactEmail();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (live && email) {
      // No message store yet: hand the message to the visitor's email app, addressed to the shop.
      const f = new FormData(event.currentTarget);
      const body = `${f.get("message")}\n\n${f.get("name")}\n${f.get("email")}\n${f.get("phone") || ""}`;
      window.location.href = `mailto:${email}?subject=${encodeURIComponent(String(f.get("subject")))}&body=${encodeURIComponent(body)}`;
    }
    setSent(true);
  };
  const chat = setting<string>("chat_label", live ? "" : "24/7 Talk with Zara");
  const chatUrl = setting<string>("chat_url", "");
  const response = setting<string>("response_time", "Within 24 hours, business days");
  return (
    <section className="contact section-pad" id="contact">
      <div className="shell contact-grid">
        <div className="contact-intro">
          <Eyebrow>CONTACT US</Eyebrow>
          <h2>
            <Lines text={setting("contact_title", "Talk to a real\nhuman.")} />
          </h2>
          <p>
            {setting(
              "contact_intro",
              "Questions before you travel or stuck at the gate? We’re here 24/7 in the app, and reply to emails within a day.",
            )}
          </p>
          <div className="contact-methods">
            {email && (
              <a href={`mailto:${email}`}>
                <span>
                  <Icon name="mail" />
                </span>
                <div>
                  <small>Email</small>
                  <b>{email}</b>
                </div>
              </a>
            )}
            {chat && (
              <a href={chatUrl || "#contact"} target={chatUrl ? "_blank" : undefined} rel="noreferrer">
                <span>
                  <Icon name="headset" />
                </span>
                <div>
                  <small>Live chat</small>
                  <b>{chat}</b>
                </div>
              </a>
            )}
            {response && (
              <div>
                <span>
                  <Icon name="clock" />
                </span>
                <div>
                  <small>Response time</small>
                  <b>{response}</b>
                </div>
              </div>
            )}
          </div>
        </div>
        <form className="contact-form" onSubmit={submit}>
          <div className="form-row">
            <label>
              Full name
              <input name="name" required placeholder="Enter your full name" />
            </label>
            <label>
              Email address
              <input name="email" required type="email" placeholder="you@example.com" />
            </label>
          </div>
          <label>
            Phone number (optional)
            <input name="phone" type="tel" placeholder={setting("phone_placeholder", "+234 800 000 0000")} />
          </label>
          <label>
            Subject
            <input name="subject" required placeholder="What can we help you with?" />
          </label>
          <label>
            Message
            <textarea name="message" required placeholder="Share your thoughts, questions or feedback…" />
          </label>
          <button className="send-button" type="submit">
            {sent ? "Message sent" : "Send message"} <Icon name="send" />
          </button>
          <p className="form-note">
            <Icon name="clockSmall" />
            {sent
              ? "Thanks! We’ll get back to you soon."
              : setting("form_note", "We typically respond within 24 hours on business days.")}
          </p>
        </form>
      </div>
    </section>
  );
}

/** Footer columns: [label, address]. Links with no address set are left out in a real shop. */
function footerLinks(): Record<string, [string, string][]> {
  const own = (label: string, key: string): [string, string] => [label, setting(key, live ? "" : "#")];
  const cols: Record<string, [string, string][]> = {
    Product: [
      ...(store.mvno ? [[store.mvno.title || "Mobile plans", "#/mobile"] as [string, string]] : []),
      ...(sellsTravel(store.mvno) ? [["Plans", "#/destinations"], ["Coverage", "#/destinations"]] as [string, string][] : []),
      own("Compatible devices", "devices_url")],
    Company: [own("About", "about_url"), own("For business", "business_url"), ["Contact", "#contact"]],
    Legal: [own("Privacy policy", "privacy_url"), own("Terms of service", "terms_url"), own("Cookies", "cookies_url")],
  };
  for (const k of Object.keys(cols)) cols[k] = cols[k].filter(([, href]) => href);
  return cols;
}

function Footer() {
  return (
    <footer>
      <div className="shell footer-top">
        <div className="footer-brand">
          <ShopLogo variant="footer" />
          <p>
            {setting(
              "footer_text",
              sellsTravel(store.mvno)
                ? "Instant eSIM data for travellers, tourists and business teams. Verify once, connect anywhere."
                : "Mobile plans with a number that’s yours.",
            )}
          </p>
        </div>
        <nav>
          {Object.entries(footerLinks()).map(([title, links]) => (
            <div key={title}>
              <h3>{title}</h3>
              {links.map(([label, href]) => (
                <a href={href} key={label} target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer">
                  {label}
                </a>
              ))}
            </div>
          ))}
        </nav>
      </div>
      <div className="shell footer-bottom">
        <p>
          © {new Date().getFullYear()} {setting("legal_name", "") || store.name}. All rights reserved.
        </p>
        <div>
          {setting("payment_methods", "Visa, Mastercard, Apple Pay, Bank transfer")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean)
            .map((item) => (
            <span key={item}>{item}</span>
          ))}
        </div>
      </div>
      <div className="shell watermark">{setting("watermark", "") || store.name.toLowerCase()}</div>
    </footer>
  );
}

function useRoute() {
  const read = () => {
    const h = window.location.hash;
    if (h.startsWith("#/login") || h.startsWith("#/signup") || h.startsWith("#/account")) return "account";
    if (h.startsWith("#/mobile")) return "mobile";
    if (h.startsWith("#/checkout/")) return "checkout";
    if (h.startsWith("#/offers-look")) return "offers-look";
    if (h.startsWith("#/order/")) return "order";
    if (h.startsWith("#/destinations/")) return "country";
    if (h.startsWith("#/destinations")) return "destinations";
    return "home";
  };
  const [route, setRoute] = useState(read);
  const [, setHash] = useState(window.location.hash); // re-render when only the details change (e.g. country to country)
  useEffect(() => {
    const onChange = () => {
      const next = read();
      setRoute(next);
      setHash(window.location.hash);
      const hash = window.location.hash;
      if (next !== "home" || hash === "#/" || hash === "") {
        window.scrollTo(0, 0);
      } else {
        setTimeout(() => document.querySelector(hash)?.scrollIntoView({ behavior: "smooth" }), 0);
      }
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

const mobileClasses = { button: "auth-submit", ghost: "kk-acc-ghost" };

/** Mobile plans with a permanent number (MVNO). */
function Mobile() {
  return (
    <main className="mobile-page">
      <div className="header-wrap">
        <Header />
      </div>
      <MobilePlansPage client={accountClient} classes={mobileClasses}
        brand={{ name: store.name, support_email: setting("contact_email", "") || store.support_email }}
        onAccount={() => { window.location.hash = "#/account/mobile"; }} />
      <Footer />
    </main>
  );
}

function Page() {
  const route = useRoute();
  if (store.mvno && (route === "mobile" || (route === "home" && !store.mvno.travel))) return <Mobile />;
  if (route === "account" && accountsOpen()) return <AccountPage header={<Header />} />;
  // The admin shows this beside the "How offers look" setting.
  if (route === "offers-look") {
    return (
      <OffersLookPreview money={(a, c) => (a == null ? "" : formatPrice(a, c))} currency={store.currency}
        classes={{ input: "", ghost: "checkout-offers-apply" }} initial={offersLook()} />
    );
  }
  if (route === "checkout") {
    const [slug = "", planId = "", rawStep = "review"] = window.location.hash
      .slice("#/checkout/".length)
      .split("?")[0]
      .split("/")
      .map(decodeURIComponent);
    const step: CheckoutStep = rawStep === "pay" || rawStep === "done" ? rawStep : "review";
    return <CheckoutPage key={`${slug}/${planId}`} slug={slug} planId={planId} step={step} />;
  }
  if (route === "order") {
    const [id = "", key = "", flag = ""] = window.location.hash.slice("#/order/".length).split("/").map(decodeURIComponent);
    return <OrderPage key={id} id={id} orderKey={key} cancelled={flag === "cancelled"} />;
  }
  if (route === "country") {
    const slug = decodeURIComponent(window.location.hash.slice("#/destinations/".length).split("?")[0]);
    return <CountryPlansPage key={slug} slug={slug} />;
  }
  if (route === "destinations") {
    const query = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("q") ?? "";
    return <DestinationsPage initialQuery={query} onBack={() => (window.location.hash = "#plans")} />;
  }
  return (
    <main>
      <div className="header-wrap">
        <Header />
      </div>
      <Hero />
      {setting("show_audiences", true) && <AudienceSection />}
      <MobilePlansSection info={store.mvno} client={accountClient} href="#/mobile" className="auth-submit" />
      {setting("show_steps", true) && <HowItWorks />}
      {setting("show_faq", true) && <FAQ />}
      {setting("show_contact", true) && <Contact />}
      <Footer />
    </main>
  );
}

export default function App() {
  return (
    <>
      <Page />
      {store.mvno && <MobileArrival client={accountClient} classes={mobileClasses} onAccount={() => { window.location.hash = "#/account/mobile"; }} />}
    </>
  );
}
