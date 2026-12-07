import { createContext, useContext, type ReactNode } from "react";
import type { Area, Block, Layout, Page } from "../spec";
import { isExternal, safeHref } from "../md";
import { Txt } from "../Section";

/** What every block can know about where it is drawn. */
export type BlockEnv = { layout: Layout; area: Area; page: Page | null; country: string | null };
export const EnvCtx = createContext<BlockEnv>({ layout: { theme: {}, top: [], bottom: [], pages: [] }, area: "page", page: null, country: null });
export const useEnv = () => useContext(EnvCtx);

export type BlockView = (p: { b: Block }) => ReactNode;

export function Btn({ label, url, look = "main", k, className = "" }: { label: string; url?: string; look?: string; k?: string; className?: string }) {
  if (!label) return null;
  const href = safeHref(url) ?? "#/";
  const cls = look === "link" ? "lnk" : look === "second" ? "btn second" : "btn";
  return (
    <a className={`${cls} ${className}`.trim()} href={href} {...(isExternal(href) ? { target: "_blank", rel: "noreferrer" } : {})}>
      {k ? <Txt k={k} value={label} /> : label}
    </a>
  );
}

/** The small line, the title and the text that open most blocks. */
export function Head({ eyebrow, title, subtitle, size = "m" }: { eyebrow?: string; title?: string; subtitle?: string; size?: string }) {
  return (
    <div className={`head size-${size}`}>
      <Txt k="eyebrow" as="p" className="eyebrow" value={eyebrow} />
      <Txt k="title" as={size === "xl" ? "h1" : "h2"} className="title" value={title} />
      <Txt k="subtitle" as="p" className="lead" value={subtitle} />
    </div>
  );
}

export function Placeholder({ children }: { children: ReactNode }) {
  return <div className="placeholder">{children}</div>;
}
