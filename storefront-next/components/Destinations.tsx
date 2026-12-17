import { flag, href, money, slugOf, type Ctx, type Destination, type StoreInfo } from "../lib/store";

export function DestinationsPage({ ctx, destinations }: { ctx: Ctx; store: StoreInfo; destinations: Destination[] }) {
  const by = new Map<string, Destination[]>();
  for (const d of destinations) {
    const k = d.continent || "Other";
    by.set(k, [...(by.get(k) ?? []), d]);
  }
  const groups = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  return (
    <section className="wrap">
      <h1 className="page-title">All destinations</h1>
      <p className="muted">{destinations.length} countries with eSIM data plans.</p>
      {groups.map(([continent, list]) => (
        <div key={continent} className="continent">
          <h2>{continent}</h2>
          <ul className="list">
            {list.map((d) => (
              <li key={d.code}>
                <a href={href(ctx, `esim/${slugOf(d.name)}`)}>
                  <span className="flag" aria-hidden>{flag(d.code)}</span>
                  <span className="name">{d.name}</span>
                  <span className="from">{d.plans} plan{d.plans === 1 ? "" : "s"} · from {money(d.from_price, d.currency)}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
