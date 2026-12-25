import { FormEvent, useEffect, useState } from "react";
import { AccountPage, useAccountLabel } from "./Auth";
import DestinationSearch from "./DestinationSearch";
import DestinationsPage from "./DestinationsPage";
import CountryPlansPage from "./CountryPlansPage";
import CheckoutPage, { OrderPage, type CheckoutStep } from "./CheckoutPage";
import { OffersLookPreview } from "@kit/offers";
import { formatPrice, offersLook } from "./plans";

import HeroVisual from "./HeroVisual";
import { ShopLogo } from "./Brand";
import { ASSETS, accountClient, go, href, live, setting, store } from "./store";
import { WalletChip } from "@kit/account";
import { MobileArrival, MobilePlansPage, MobilePlansSection, sellsTravel, type MobileShelf } from "@kit/mvno";

const A = `${ASSETS}assets/`;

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

function Header({ mounted }: { mounted: boolean }) {
  const label = useAccountLabel();
  const accountLabel = mounted ? label : "Login/Signup";
  return (
    <header className="topbar">
      <a href={href("#/")} aria-label={`${store.name} home`}>
        <ShopLogo />
      </a>
      {accountsOpen() ? (
        <span className="topbar-end">
          {mounted && <WalletChip client={accountClient} href={href("#/account/wallet")} />}
          {store.mvno && <a className="topbar-link" href={href("#/mobile")}>{store.mvno.title || "Mobile plans"}</a>}
          <a className="login-button" href={href("#/account")}>
            {accountLabel}
          </a>
        </span>
      ) : (
        <a className="login-button" href={href("#/destinations")}>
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
              <a href={live ? href("#/destinations") : (card.href ?? "#contact")}>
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
      ...(store.mvno ? [[store.mvno.title || "Mobile plans", href("#/mobile")] as [string, string]] : []),
      ...(sellsTravel(store.mvno) ? [["Plans", href("#/destinations")], ["Coverage", href("#/destinations")]] as [string, string][] : []),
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

/** Which page an address shows: the path after the shop's base ("", "destinations/japan", ...). */
export type Route =
  | { page: "home" }
  | { page: "account" }
  | { page: "mobile" }
  | { page: "offers-look" }
  | { page: "destinations"; query: string }
  | { page: "country"; slug: string }
  | { page: "checkout"; slug: string; planId: string; step: CheckoutStep }
  | { page: "order"; id: string; key: string; cancelled: boolean };

export function routeOf(path: string, query: Record<string, string | undefined>): Route {
  const parts = path.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  // Back from the payment page with ?order=&key= (and &cancelled=1), whichever page it was.
  if (query.order && query.key) return { page: "order", id: query.order, key: query.key, cancelled: !!query.cancelled };
  switch (parts[0]) {
    case "account":
    case "login":
    case "signup":
      return { page: "account" };
    case "mobile":
      return { page: "mobile" };
    case "offers-look":
      return { page: "offers-look" };
    case "checkout": {
      const raw = parts[3] ?? "review";
      const step: CheckoutStep = raw === "pay" || raw === "done" ? raw : "review";
      return { page: "checkout", slug: parts[1] ?? "", planId: parts[2] ?? "", step };
    }
    case "destinations":
      return parts[1] ? { page: "country", slug: parts[1] } : { page: "destinations", query: query.q ?? "" };
    default:
      return { page: "home" };
  }
}

/** Old "#/..." links (bookmarks, the kit's own buttons) go to the page's real address. */
function useHashLinks() {
  useEffect(() => {
    const follow = () => {
      const h = window.location.hash;
      if (h.startsWith("#/") && !h.startsWith("#/account")) go(h);
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
}

/** True once the page runs in the browser (parts that read the browser's storage wait for it). */
function useMounted() {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(true), []);
  return on;
}

const mobileClasses = { button: "auth-submit", ghost: "kk-acc-ghost" };

/** The plans the server fetched for this page (see components/EmosimShop.tsx). */
let mobileShelf: MobileShelf | null = null;
export const primeMobile = (s: MobileShelf | null) => { mobileShelf = s; };

/** Mobile plans with a permanent number (MVNO). */
function Mobile({ mounted }: { mounted: boolean }) {
  return (
    <main className="mobile-page">
      <div className="header-wrap">
        <Header mounted={mounted} />
      </div>
      <MobilePlansPage client={accountClient} classes={mobileClasses} initial={mobileShelf}
        brand={{ name: store.name, support_email: setting("contact_email", "") || store.support_email }}
        onAccount={() => { go("#/account/mobile"); }} />
      <Footer />
    </main>
  );
}

function Page({ route, mounted }: { route: Route; mounted: boolean }) {
  if (store.mvno && (route.page === "mobile" || (route.page === "home" && !store.mvno.travel))) return <Mobile mounted={mounted} />;
  if (route.page === "account" && accountsOpen()) return mounted ? <AccountPage header={<Header mounted />} /> : <main className="auth-page" />;
  // The admin shows this beside the "How offers look" setting.
  if (route.page === "offers-look") {
    return (
      <OffersLookPreview money={(a, c) => (a == null ? "" : formatPrice(a, c))} currency={store.currency}
        classes={{ input: "", ghost: "checkout-offers-apply" }} initial={offersLook()} />
    );
  }
  if (route.page === "checkout") {
    if (!mounted) return <main className="checkout-page" aria-busy="true" />;
    return <CheckoutPage key={`${route.slug}/${route.planId}`} slug={route.slug} planId={route.planId} step={route.step} />;
  }
  if (route.page === "order") {
    if (!mounted) return <main className="checkout-page" aria-busy="true" />;
    return <OrderPage key={route.id} id={route.id} orderKey={route.key} cancelled={route.cancelled} />;
  }
  if (route.page === "country") return <CountryPlansPage key={route.slug} slug={route.slug} />;
  if (route.page === "destinations") {
    return <DestinationsPage initialQuery={route.query} onBack={() => window.location.assign(href("#/") + "#plans")} />;
  }
  return (
    <main>
      <div className="header-wrap">
        <Header mounted={mounted} />
      </div>
      <Hero />
      {setting("show_audiences", true) && <AudienceSection />}
      <MobilePlansSection info={store.mvno} client={accountClient} href={href("#/mobile")} className="auth-submit" initial={mobileShelf} />
      {setting("show_steps", true) && <HowItWorks />}
      {setting("show_faq", true) && <FAQ />}
      {setting("show_contact", true) && <Contact />}
      <Footer />
    </main>
  );
}

export default function App({ route }: { route: Route }) {
  useHashLinks();
  const mounted = useMounted();
  return (
    <>
      <Page route={route} mounted={mounted} />
      {store.mvno && <MobileArrival client={accountClient} classes={mobileClasses} onAccount={() => { go("#/account/mobile"); }} />}
    </>
  );
}
