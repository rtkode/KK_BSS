import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { visibleSettings } from "@/app/nav";
import { useMe } from "@/app/queries";

/** Settings hub: every setting the user can open, grouped by what it is for. */
export function SettingsHomePage() {
  const { data: me } = useMe();
  const sections = visibleSettings(me?.permissions);
  return (
    <>
      <PageHeader title="Settings" subtitle={`Everything that controls how ${me?.tenant_name ?? "your platform"} looks, sends email and keeps data safe.`} />
      <div className="space-y-8">
        {sections.map((s) => (
          <section key={s.title}>
            <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <h2 className="text-sm font-semibold text-slate-800">{s.title}</h2>
              <p className="text-xs text-slate-400">{s.hint}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {s.items.map((i) => (
                <Link key={i.to} to={i.to} className="shadow-card group flex items-start gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 transition hover:-translate-y-0.5 hover:border-slate-300">
                  <span className="brand-tile-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"><i.icon className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-900">{i.label}</span>
                    <span className="mt-0.5 block text-sm leading-snug text-slate-500">{i.hint}</span>
                  </span>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-300 transition group-hover:text-slate-700" />
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
