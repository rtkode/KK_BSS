/** The Text block's light formatting, drawn as React elements (never as HTML): blank lines make
 *  paragraphs, lines starting with "- " a list, **bold**, *italic* and [label](link). */
import type { ReactNode } from "react";

const SAFE = /^(https?:\/\/|mailto:|tel:|#)/i;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|\*(.+?)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let at = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<strong key={k}>{m[1]}</strong>);
    else if (m[2]) out.push(<em key={k}>{m[2]}</em>);
    else if (m[3]) {
      const href = SAFE.test(m[4]) ? m[4] : "#";
      const ext = /^https?:/i.test(href);
      out.push(<a key={k} href={href} {...(ext ? { target: "_blank", rel: "noreferrer" } : {})}>{m[3]}</a>);
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const blocks = text.replace(/\r/g, "").split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return (
    <>
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^[-*] /.test(l))) {
          return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.slice(2), `${i}-${j}`)}</li>)}</ul>;
        }
        if (/^#{1,3} /.test(b)) return <h3 key={i}>{inline(b.replace(/^#{1,3} /, ""), `${i}`)}</h3>;
        return <p key={i}>{lines.flatMap((l, j) => (j ? [<br key={`br${j}`} />, ...inline(l, `${i}-${j}`)] : inline(l, `${i}-${j}`)))}</p>;
      })}
    </>
  );
}

/** A link a partner typed: only web, email, phone and in-page links are followed. */
export const safeHref = (u: string | null | undefined) => (u && SAFE.test(u.trim()) ? u.trim() : u?.startsWith("/") ? u : undefined);
export const isExternal = (u?: string) => !!u && /^https?:/i.test(u);
