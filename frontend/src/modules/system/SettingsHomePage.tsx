import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useNav } from "@/app/nav";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { RunUpdatesCard } from "@/modules/devtools/RunUpdates";
import { Spinner } from "@/ui";

/** Settings hub: every page in the Settings module (as set up in Settings > Menu). */
export function SettingsHomePage() {
  const t = useT();
  const { data: me } = useMe();
  const nav = useNav();
  const group = nav.find("/settings")?.group;
  const items = (group?.items ?? []).filter((i) => i.to !== "/settings");
  return (
    <>
      <PageHeader title={t("settings.title")} subtitle={t("settings.subtitle", { account: me?.tenant_name ?? t("settings.yourPlatform") })} />
      {nav.loading ? <Spinner /> : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {items.map((i) => (
            <Link key={i.id} to={i.to} className="shadow-card group flex items-start gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 transition hover:-translate-y-0.5 hover:border-slate-300">
              <span className="brand-tile-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"><i.icon className="h-5 w-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-slate-900">{i.label}</span>
                <span className="mt-0.5 block text-sm leading-snug text-slate-500">{i.hint}</span>
              </span>
              <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-300 transition group-hover:text-slate-700" />
            </Link>
          ))}
        </div>
      )}
      <RunUpdatesCard />
    </>
  );
}
