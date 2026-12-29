/**
 * A headline written the way the telko.lab logo is: soft words in an italic serif, strong words
 * in heavy sans, and the red dot as the full stop, with the logo's level and upright lines.
 * Only the telko.lab themes draw it (index.css, "telko.lab theme"); in every other theme this is
 * the plain text.
 */
export function Signature({ children }: { children: string }) {
  const text = children.trim();
  const end = /[.?!]$/.exec(text)?.[0];
  const [soft, strong] = voices(end === "." ? text.slice(0, -1) : text);
  return (
    <span className="sig">
      {soft && <><span className="sig-soft">{soft}</span>{" "}</>}
      <span className="sig-strong">{strong}</span>
      {end === "." && <span className="sig-period">.</span>}
      {(!end || end === ".") && <i aria-hidden className="sig-dot" />}
    </span>
  );
}

/** Where the voice changes: after the last full sentence, else after a comma, else halfway. */
export function voices(text: string): [string, string] {
  const cut = /^(.*[.?!])\s+(\S.*)$/.exec(text) ?? /^([^,]*,)\s+(\S.*)$/.exec(text);
  if (cut) return [cut[1]!, cut[2]!];
  const words = text.split(/\s+/);
  const half = Math.floor(words.length / 2);
  return [words.slice(0, half).join(" "), words.slice(half).join(" ")];
}
