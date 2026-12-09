import { ArrowUpRight, Plane } from "lucide-react";
import { Link } from "react-router-dom";
import { useT } from "@/i18n";
import { destinationCounts, useDestinationRates } from "@/modules/geo/DestinationRatesPage";

/** Dashboard shortcut to Master data > Destination rates, with its headline counts. */
export function DestinationRatesCard() {
  const t = useT();
  const data = useDestinationRates();
  const c = destinationCounts(data.data);
  const facts = [
    { key: "served", to: "?show=served", value: c.served },
    { key: "choice", to: "?show=choice", value: c.choice },
    { key: "none", to: "?show=none", value: c.none },
  ] as const;
  return (
    <section className="mt-8" data-testid="destination-rates-card">
      <div className="shadow-card flex flex-col gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 md:flex-row md:items-center">
        <Link to="/master-data/destination-rates" className="group flex min-w-0 flex-1 items-center gap-4">
          <span className="brand-tile flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-white"><Plane className="h-6 w-6" /></span>
          <span className="min-w-0">
            <span className="flex items-center gap-1 font-semibold text-slate-900">{t("geo.destinations.title")}<ArrowUpRight className="h-4 w-4 text-slate-300 transition group-hover:text-slate-700" /></span>
            <span className="block text-sm text-slate-500">
              {data.data ? t("geo.destinations.card.sub", { countries: c.countries, suppliers: c.suppliers }) : t("geo.destinations.subtitle")}
            </span>
          </span>
        </Link>
        {data.data && (
          <div className="grid grid-cols-3 gap-2 md:w-[26rem]">
            {facts.map((f) => (
              <Link key={f.key} to={`/master-data/destination-rates${f.to}`} className="rounded-xl border border-slate-100 px-3 py-2 transition hover:border-slate-200 hover:bg-slate-50">
                <span className={f.key === "none" && f.value > 0 ? "block text-xl font-semibold tabular-nums text-amber-700" : "block text-xl font-semibold tabular-nums text-slate-900"}>{f.value}</span>
                <span className="block truncate text-[0.7rem] text-slate-500">{t(`geo.destinations.tiles.${f.key}`)}</span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
