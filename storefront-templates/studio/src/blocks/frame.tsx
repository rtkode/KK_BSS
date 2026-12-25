/** Header and footer blocks: the announcement bar, the header with its menu, the footer. */
import { useEffect, useState } from "react";
import { accountClient, logoUrl, store } from "@kit/store";
import { WalletChip, useSignedIn } from "@kit/account";
import { sellsTravel } from "@kit/mvno";
import { inBuilder } from "../builder";
import { Icon } from "../icons";
import { tr } from "../i18n";
import { isExternal, safeHref } from "../md";
import { Txt } from "../Section";
import { prop, str, type Block } from "../spec";
import { Btn, useEnv } from "./common";

export function Announcement({ b }: { b: Block }) {
  const key = `kk-ann-${store.slug}-${str(b, "text").length}`;
  const [closed, setClosed] = useState(() => { try { return !inBuilder && sessionStorage.getItem(key) === "1"; } catch { return false; } });
  if (closed) return null;
  const link = str(b, "link_label");
  return (
    <div className="announce">
      <Icon name={str(b, "icon")} size={16} />
      <Txt k="text" as="span" />
      {link && <a className="announce-link" href={safeHref(str(b, "link_url")) ?? "#/"}><Txt k="link_label" /> →</a>}
      {prop<boolean>(b, "closable") && (
        <button type="button" className="announce-x" aria-label={tr("Close this message")}
          onClick={() => { setClosed(true); try { sessionStorage.setItem(key, "1"); } catch { /* private window */ } }}>
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}

export function Logo({ height = 36, showName = false }: { height?: number; showName?: boolean }) {
  const url = logoUrl();
  const [broken, setBroken] = useState(false);
  const img = url && !broken;
  return (
    <a href="#/" className="logo" aria-label={store.name}>
      {img ? <img src={url} alt={store.name} style={{ height }} onError={() => setBroken(true)} /> : <span className="logo-mark" aria-hidden="true" />}
      {(!img || showName) && <span className="logo-name">{store.name}</span>}
    </a>
  );
}

function AccountLink() {
  const signedIn = useSignedIn(store.slug);
  return <><WalletChip client={accountClient} /><a className="nav-account" href="#/account"><Icon name="user" size={18} />{signedIn ? tr("My account") : tr("Sign in")}</a></>;
}

export function Header({ b }: { b: Block }) {
  const env = useEnv();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener("hashchange", close);
    return () => window.removeEventListener("hashchange", close);
  }, []);
  const travel = inBuilder || sellsTravel(store.mvno);
  const own = (prop<{ label?: string; url?: string }[]>(b, "links") ?? []).filter((l) => l.label && (travel || !/^#(\/(destinations|d\/)|[^/])/.test(l.url ?? "")));
  const links = [
    ...own,
    ...(!inBuilder && store.mvno && !own.some((l) => l.url === "#/mobile") ? [{ label: store.mvno.title || tr("Mobile plans"), url: "#/mobile" }] : []),
    ...(prop<boolean>(b, "show_pages") ? env.layout.pages.filter((p) => p.key === "custom" && p.nav).map((p) => ({ label: p.title, url: `#/p/${p.slug}` })) : []),
  ];
  const layout = str(b, "layout");
  return (
    <div className={`header lay-${layout}`}>
      <Logo height={Number(prop(b, "logo_height")) || 36} showName={prop<boolean>(b, "show_name")} />
      <nav className={open ? "menu open" : "menu"} aria-label={tr("Menu")}>
        {links.map((l, i) => {
          const href = safeHref(l.url) ?? "#/";
          return <a key={i} href={href} {...(isExternal(href) ? { target: "_blank", rel: "noreferrer" } : {})}>{l.label}</a>;
        })}
        {store.accounts && prop<boolean>(b, "show_account") && <AccountLink />}
      </nav>
      <div className="header-end">
        <Btn label={str(b, "button_label")} url={!travel && /^#\/(destinations|d\/)/.test(str(b, "button_url")) ? "#/mobile" : str(b, "button_url")} k="button_label" className="small" />
        <button type="button" className="burger" aria-label={tr("Menu")} aria-expanded={open} onClick={() => setOpen(!open)}><i /><i /><i /></button>
      </div>
    </div>
  );
}

const SOCIAL: Record<string, string> = { x: "x_social" };

export function Footer({ b }: { b: Block }) {
  const links = prop<{ column?: string; label?: string; url?: string }[]>(b, "links") ?? [];
  const cols = new Map<string, { label: string; url: string }[]>();
  for (const l of links) if (l.label) cols.set(l.column || "", [...(cols.get(l.column || "") ?? []), { label: l.label, url: l.url ?? "" }]);
  const social = (prop<{ network?: string; url?: string }[]>(b, "social") ?? []).filter((s) => s.network && s.url);
  const email = prop<boolean>(b, "show_contact") ? store.support_email : null;
  return (
    <div className="footer">
      <div className="footer-grid">
        <div className="footer-about">
          <Logo />
          <Txt k="about" as="p" />
          {email && <a className="footer-mail" href={`mailto:${email}`}>{email}</a>}
          {social.length > 0 && (
            <div className="social">
              {social.map((s, i) => <a key={i} href={safeHref(s.url) ?? "#"} target="_blank" rel="noreferrer" aria-label={s.network}><Icon name={SOCIAL[s.network!] ?? s.network!} size={18} /></a>)}
            </div>
          )}
        </div>
        {[...cols.entries()].map(([title, items]) => (
          <div key={title} className="footer-col">
            {title && <h4>{title}</h4>}
            {items.map((l, i) => {
              const href = safeHref(l.url) ?? "#/";
              return <a key={i} href={href} {...(isExternal(href) ? { target: "_blank", rel: "noreferrer" } : {})}>{l.label}</a>;
            })}
          </div>
        ))}
      </div>
      <div className="footer-base">
        <span>© {new Date().getFullYear()} {str(b, "legal") || store.name}. {tr("All rights reserved.")}</span>
        {prop<boolean>(b, "show_payments") && <span className="secure"><Icon name="lock" size={14} /> {tr("Secure payments")}</span>}
      </div>
    </div>
  );
}
