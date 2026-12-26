import { OwnWallet } from "@/modules/wallets/WalletBand";
import { ArrowUpRight, Minimize2, type LucideIcon } from "lucide-react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { useNav } from "@/app/nav";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { AutomationPanel } from "@/modules/automation/AutomationPanel";
import { CommerceSection } from "./CommerceSection";
import { DestinationRatesCard } from "./DestinationRatesCard";
import { dashViewOf, opsDashboard } from "./dashView";
import { EsimAlarms } from "./EsimAlarms";
import { HomeHero } from "./HomeHero";
import { KeyDashboard } from "./KeyDashboard";
import { OpsDashboard } from "./OpsDashboard";
import { ResellerHome } from "./ResellerHome";

export function DashboardPage() {
  const t = useT();
  const { data: me } = useMe();
  const ops = opsDashboard(me);
  const nav = useNav();
  // Someone who only works support tickets goes straight to them.
  const ticketsOnly = !!me && me.permissions.length > 0 && me.permissions.every((p) => p.startsWith("tickets."));
  const shortcuts = nav.pages.map((p) => p.item).filter((n) => n.to !== "/" && n.to !== "/settings").slice(0, 8);

  const [params] = useSearchParams();
  // The platform's people open on the key view (one screen) unless they chose the full one.
  const keyView = !!me && ops && params.get("dash") !== "full" && dashViewOf(me) === "key";

  if (ticketsOnly) return <Navigate to="/service/tickets" replace />;
  if (keyView) return <KeyDashboard me={me} />;
  return (
    <>
      {me && ops && params.get("dash") === "full" && dashViewOf(me) === "key" && (
        <div className="mb-3 flex justify-end">
          <Link to="/" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900">
            <Minimize2 className="h-3.5 w-3.5" />{t("dashboard.key.backToKey")}
          </Link>
        </div>
      )}
      <OwnWallet className="mb-6" />
      {me && !ops && <div className="mb-8"><HomeHero me={me} /></div>}
      {me?.permissions.includes("customers.view") && <EsimAlarms className="mb-6" />}
      {me && !ops && me.tenant_type !== "reseller" && <CommerceSection />}
      {me?.tenant_type === "reseller" && <ResellerHome tenantId={me.tenant_id} />}
      {me && ops && <OpsDashboard me={me} />}
      {me?.tenant_type === "platform" && me.permissions.includes("suppliers.view") && <DestinationRatesCard />}
      {me?.permissions.includes("automation.view") && <AutomationPanel />}

      {shortcuts.length > 0 && (
        <section className="mt-8">
          <SectionTitle icon={ArrowUpRight} title={t("dashboard.jumpBack")} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {shortcuts.map((n) => (
              <Link key={n.to} to={n.to} className="shadow-card group flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 transition hover:-translate-y-0.5 hover:border-slate-300">
                <span className="brand-tile-soft flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"><n.icon className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-slate-900">{n.label}</span>
                  <span className="block truncate text-xs text-slate-500">{n.hint}</span>
                </span>
                <ArrowUpRight className="h-4 w-4 text-slate-300 transition group-hover:text-slate-700" />
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function SectionTitle({ icon: Icon, title, note }: { icon: LucideIcon; title: string; note?: string }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <Icon className="h-4 w-4 text-slate-400" />
      <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
      {note && <span className="text-xs text-slate-400">· {note}</span>}
    </div>
  );
}
