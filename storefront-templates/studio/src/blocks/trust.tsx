/** Trust and information: features, steps, numbers, reviews, questions, logos, call to action,
 *  countdown, contact. */
import { useEffect, useState } from "react";
import { store } from "@kit/store";
import { inBuilder } from "../builder";
import { imageUrl } from "../data";
import { Icon } from "../icons";
import { tr } from "../i18n";
import { safeHref } from "../md";
import { Txt } from "../Section";
import { prop, str, type Block } from "../spec";
import { Btn, Head, Placeholder } from "./common";

type Row = Record<string, string | number | undefined>;
const rows = (b: Block, key: string) => (prop<Row[]>(b, key) ?? []).filter((r) => Object.values(r).some((v) => v !== undefined && v !== ""));

export function Features({ b }: { b: Block }) {
  const items = rows(b, "items");
  return (
    <div>
      <Head title={str(b, "title")} subtitle={str(b, "subtitle")} />
      <div className={`grid features look-${str(b, "look")}`} style={{ ["--cols" as string]: prop(b, "columns") }}>
        {items.map((it, i) => (
          <div key={i} className="feature">
            <span className="feature-icon"><Icon name={String(it.icon || "check")} /></span>
            <div>
              <h3>{it.title}</h3>
              {it.text && <p>{it.text}</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Steps({ b }: { b: Block }) {
  const items = rows(b, "items");
  return (
    <div>
      <Head title={str(b, "title")} />
      <ol className={`steps look-${str(b, "look")}`} style={{ ["--cols" as string]: Math.max(1, items.length) }}>
        {items.map((it, i) => (
          <li key={i} className="step">
            <span className="step-n">{i + 1}</span>
            <h3>{it.title}</h3>
            {it.text && <p>{it.text}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Stats({ b }: { b: Block }) {
  const items = rows(b, "items");
  return (
    <div className="stats" style={{ ["--cols" as string]: Math.max(1, items.length) }}>
      {items.map((it, i) => <div key={i} className="stat"><b>{it.value}</b><span>{it.label}</span></div>)}
    </div>
  );
}

function Stars({ n }: { n: number }) {
  return <span className="stars" aria-label={`${n}/5`}>{"★★★★★".slice(0, n)}<i>{"★★★★★".slice(n)}</i></span>;
}

export function Testimonials({ b }: { b: Block }) {
  const items = rows(b, "items");
  const look = str(b, "look");
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (look !== "quote" || items.length < 2 || inBuilder) return;
    const t = window.setInterval(() => setAt((x) => (x + 1) % items.length), 6000);
    return () => window.clearInterval(t);
  }, [look, items.length]);
  if (look === "quote" && items.length) {
    const it = items[at % items.length];
    return (
      <div className="quote-one">
        <Txt k="title" as="h2" className="title" />
        <blockquote key={at}>“{it.quote}”</blockquote>
        <p className="who"><Stars n={Number(it.rating) || 5} /> {it.name}{it.detail ? ` · ${it.detail}` : ""}</p>
        {items.length > 1 && <div className="dots">{items.map((_, i) => <button key={i} type="button" aria-label={`${i + 1}`} className={i === at % items.length ? "on" : ""} onClick={() => setAt(i)} />)}</div>}
      </div>
    );
  }
  return (
    <div>
      <Head title={str(b, "title")} />
      <div className="grid reviews" style={{ ["--cols" as string]: Math.min(3, Math.max(1, items.length)) }}>
        {items.map((it, i) => (
          <figure key={i} className="review">
            <Stars n={Number(it.rating) || 5} />
            <blockquote>“{it.quote}”</blockquote>
            <figcaption><b>{it.name}</b>{it.detail && <span>{it.detail}</span>}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}

export function Faq({ b }: { b: Block }) {
  const items = rows(b, "items");
  return (
    <div>
      <Head title={str(b, "title")} />
      <div className={`faq look-${str(b, "look")}`}>
        {items.map((it, i) => (
          <details key={i} open={i === 0 && prop<boolean>(b, "open_first")}>
            <summary>{it.q}<Icon name="down" size={18} /></summary>
            <p>{it.a}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

export function Logos({ b }: { b: Block }) {
  const items = rows(b, "items");
  return (
    <div>
      <Txt k="title" as="p" className="eyebrow center-text" />
      <div className={prop<boolean>(b, "grey") ? "logos grey" : "logos"}>
        {items.map((it, i) => {
          const pic = imageUrl(it.image);
          const inner = pic ? <img src={pic} alt={String(it.name ?? "")} loading="lazy" /> : <span className="logo-word">{it.name}</span>;
          const href = safeHref(String(it.url ?? ""));
          return href ? <a key={i} href={href} target="_blank" rel="noreferrer">{inner}</a> : <span key={i}>{inner}</span>;
        })}
      </div>
    </div>
  );
}

export function Cta({ b }: { b: Block }) {
  const pic = imageUrl(prop(b, "image"));
  const code = str(b, "code");
  const [copied, setCopied] = useState(false);
  return (
    <div className={`cta look-${str(b, "look")}${pic ? " has-pic" : ""}`}>
      <div className="cta-copy">
        <Txt k="title" as="h2" className="title" />
        <Txt k="text" as="p" className="lead" />
        <div className="row">
          <Btn label={str(b, "button_label")} url={str(b, "button_url")} k="button_label" />
          {code && (
            <button type="button" className="code" onClick={() => { void navigator.clipboard?.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1800); }}>
              {tr("Code")}: <b>{code}</b> <small>{copied ? tr("Copied") : tr("Copy")}</small>
            </button>
          )}
        </div>
      </div>
      {pic && <img className="cta-pic" src={pic} alt="" loading="lazy" />}
    </div>
  );
}

function left(ends: string, now: number): number[] | null {
  const t = Date.parse(ends);
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.floor((t - now) / 1000));
  return [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60), s % 60];
}

export function Countdown({ b }: { b: Block }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);
  const parts = left(str(b, "ends"), now);
  const over = !parts || parts.every((x) => x === 0);
  if (over && !inBuilder) return null;
  return (
    <div className="countdown">
      {over && <Placeholder>{tr("This sale has ended: customers don't see this block.")}</Placeholder>}
      <Txt k="title" as="h2" className="title small" />
      <div className="clock">
        {(parts ?? [0, 0, 0, 0]).map((v, i) => (
          <span key={i}><b>{String(v).padStart(2, "0")}</b><small>{tr(["day", "hrs", "min", "sec"][i])}</small></span>
        ))}
      </div>
      <Txt k="text" as="p" className="lead" />
      <div className="row"><Btn label={str(b, "button_label")} url={str(b, "button_url")} k="button_label" /></div>
    </div>
  );
}

export function Contact({ b }: { b: Block }) {
  const email = str(b, "email") || store.support_email || "";
  const phone = str(b, "phone");
  const wa = str(b, "whatsapp").replace(/[^0-9]/g, "");
  const hours = str(b, "hours");
  return (
    <div className="contact">
      <div>
        <Txt k="title" as="h2" className="title" />
        <Txt k="text" as="p" className="lead" />
      </div>
      <div className="contact-cards">
        {email && <a className="contact-card" href={`mailto:${email}`}><Icon name="chat" /><span><small>{tr("Email")}</small>{email}</span></a>}
        {phone && <a className="contact-card" href={`tel:${phone.replace(/\s/g, "")}`}><Icon name="phone" /><span><small>{tr("Phone")}</small>{phone}</span></a>}
        {wa && <a className="contact-card" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer"><Icon name="whatsapp" /><span><small>WhatsApp</small>{str(b, "whatsapp")}</span></a>}
        {hours && <div className="contact-card"><Icon name="clock" /><span><small>{tr("Hours")}</small><Txt k="hours" /></span></div>}
      </div>
    </div>
  );
}
