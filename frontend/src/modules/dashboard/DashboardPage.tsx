import { ArrowUpRight, Minimize2, RotateCw, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { type Me } from "@/api/client";
import { useNav } from "@/app/nav";
import { RefreshButton } from "@/app/RefreshButton";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { cx } from "@/ui";
import { AutomationPanel } from "@/modules/automation/AutomationPanel";
import { MyRateCardButton } from "@/modules/network/MyRateCardButton";
import { CommerceSection } from "./CommerceSection";
import { DestinationRatesCard } from "./DestinationRatesCard";
import { EsimAlarms } from "./EsimAlarms";
import { KeyDashboard } from "./KeyDashboard";
import { OpsDashboard } from "./OpsDashboard";
import { ResellerHome } from "./ResellerHome";

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? "dashboard.morning" : h < 18 ? "dashboard.afternoon" : "dashboard.evening";
}

export function DashboardPage() {
  const t = useT();
  const { data: me } = useMe();
  const ops = me?.tenant_type === "platform" && me.permissions.includes("platform.settings.view");
  const nav = useNav();
  // Someone who only works support tickets goes straight to them.
  const ticketsOnly = !!me && me.permissions.length > 0 && me.permissions.every((p) => p.startsWith("tickets."));
  const shortcuts = nav.pages.map((p) => p.item).filter((n) => n.to !== "/" && n.to !== "/settings").slice(0, 8);

  const [params] = useSearchParams();
  // The super admin opens on the key view (one screen) unless they chose the full one.
  const keyView = !!me && ops && params.get("dash") !== "full" && (me.appearance?.dashboard_view ?? "key") === "key";

  if (ticketsOnly) return <Navigate to="/service/tickets" replace />;
  if (keyView) return <KeyDashboard me={me} />;
  return (
    <>
      {me && ops && params.get("dash") === "full" && (me.appearance?.dashboard_view ?? "key") === "key" && (
        <div className="mb-3 flex justify-end">
          <Link to="/" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900">
            <Minimize2 className="h-3.5 w-3.5" />{t("dashboard.key.backToKey")}
          </Link>
        </div>
      )}
      {me && !ops && <div className="mb-8 flex items-start gap-3"><div className="min-w-0 max-w-xl flex-1"><WelcomeCard me={me} /></div><div className="ml-auto flex shrink-0 flex-col-reverse items-end gap-3 sm:flex-row sm:items-center"><MyRateCardButton me={me} /><RefreshButton /></div></div>}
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

/** A compact welcome card; turn it over for account details. */
function WelcomeCard({ me, modulesOn }: { me: Me; modulesOn?: number }) {
  const t = useT();
  const cat = useCatalog();
  const lang = getLanguage();
  const roles = me.roles.map((r) => cat.role(r)).join(", ");
  const [back, setBack] = useState(false);
  const now = new Date();
  const first = me.full_name.split(" ")[0];
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const flip = () => setBack((v) => !v);
  const turn = (label: string) => (
    <button type="button" onClick={flip} aria-label={label} title={label}
      className="absolute right-3 top-3 z-10 rounded-full bg-white/15 p-1.5 text-white/80 ring-1 ring-white/25 transition hover:rotate-90 hover:bg-white/25 hover:text-white">
      <RotateCw className="h-3.5 w-3.5" />
    </button>
  );
  const face = "hero absolute inset-0 overflow-hidden rounded-2xl p-5 text-white [backface-visibility:hidden]";
  return (
    <div className="col-span-2 h-[9rem] [perspective:1200px] xl:col-span-1">
      <div className={cx("relative h-full w-full transition-transform duration-700 ease-[cubic-bezier(.2,.8,.2,1)] [transform-style:preserve-3d] motion-reduce:transition-none", back && "[transform:rotateY(180deg)]")}>
        {/* Front */}
        <section aria-hidden={back} className={cx(face, back && "pointer-events-none")}>
          <div aria-hidden className="hero-grid absolute inset-0 opacity-30" />
          <div aria-hidden className="absolute -right-10 -top-16 h-40 w-40 rounded-full bg-white/15 blur-2xl" />
          {turn(t("dashboard.showDetails"))}
          <div className="relative flex h-full flex-col">
            <p className="text-[0.68rem] font-medium uppercase tracking-[0.16em] text-white/70">
              {now.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "short" })}
            </p>
            <h1 className="font-display mt-1 truncate pr-8 text-[1.55rem] leading-tight">{t(greeting(now), { name: first })}</h1>
            <p className="mt-auto truncate text-sm text-white/80">
              <b className="font-semibold text-white">{me.tenant_name}</b>{me.roles.length ? <> · {roles}</> : null}
            </p>
          </div>
        </section>
        {/* Back */}
        <section aria-hidden={!back} className={cx(face, "[transform:rotateY(180deg)]", !back && "pointer-events-none")}>
          {turn(t("dashboard.backToGreeting"))}
          <dl className="relative grid h-full grid-cols-2 content-center gap-x-4 gap-y-2.5 pr-6 text-sm">
            <Info label={t("dashboard.signedInAs")} value={me.email} />
            <Info label={t("dashboard.account")} value={`${me.tenant_name} (${cat.tenantType(me.tenant_type)})`} />
            <Info label={t("dashboard.twoFactor")} value={!me.two_factor_on ? t("dashboard.offForEveryone") : me.mfa_enabled ? t("dashboard.onForYou") : t("dashboard.notSetUp")} />
            <Info label={modulesOn !== undefined ? t("dashboard.modulesOnLabel") : t("dashboard.yourRole")} value={modulesOn !== undefined ? String(modulesOn) : roles} />
            <Info label={t("dashboard.localTime")} value={`${now.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })} · ${zone}`} wide />
          </dl>
        </section>
      </div>
    </div>
  );
}

function Info({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cx("min-w-0", wide && "col-span-2")}>
      <dt className="text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-white/60">{label}</dt>
      <dd className="truncate font-medium text-white" title={value}>{value}</dd>
    </div>
  );
}
