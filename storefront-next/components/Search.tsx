import { useMemo, useState } from "react";
import { flag, href, type Ctx } from "../lib/store";

type Item = { code: string; name: string; slug: string };

/** Destination search. Rendered on the server as a working form (it opens /destinations);
 *  in the browser it suggests countries as you type. */
export function Search({ ctx, destinations }: { ctx: Ctx; destinations: Item[] }) {
  const [q, setQ] = useState("");
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return destinations.filter((d) => d.name.toLowerCase().includes(s) || d.code.toLowerCase() === s).slice(0, 6);
  }, [q, destinations]);
  return (
    <form className="search" action={`${ctx.base}destinations`} method="get" role="search"
      onSubmit={(e) => { if (hits[0]) { e.preventDefault(); window.location.assign(href(ctx, `esim/${hits[0].slug}`)); } }}>
      {ctx.preview && <input type="hidden" name="preview" value={ctx.preview} />}
      <input aria-label="Where are you going?" placeholder="Where are you going?" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      <button className="btn" type="submit">Find plans</button>
      {hits.length > 0 && (
        <ul className="suggest">
          {hits.map((d) => <li key={d.code}><a href={href(ctx, `esim/${d.slug}`)}>{flag(d.code)} {d.name}</a></li>)}
        </ul>
      )}
    </form>
  );
}
