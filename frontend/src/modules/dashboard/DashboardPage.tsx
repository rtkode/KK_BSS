import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Boxes, Building2, CircleCheck, Clock, Database, Users, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { visiblePages } from "@/app/nav";
import { keys, useMe } from "@/app/queries";
import { Alert, Spinner, cx } from "@/ui";

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function DashboardPage() {
  const { data: me } = useMe();
  const canView = me?.permissions.includes("platform.settings.view");
  const status = useQuery({
    queryKey: keys.system,
    enabled: !!canView,
    queryFn: () => call(api.GET("/api/v1/system/status")),
  });
  const shortcuts = visiblePages(me?.permissions).map((p) => p.item).filter((n) => n.to !== "/" && n.to !== "/settings").slice(0, 8);
  const first = me?.full_name?.split(" ")[0] ?? "";
  const today = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

  return (
    <>
      {/* Hero */}
      <section className="hero relative mb-8 overflow-hidden rounded-3xl p-7 text-white sm:p-9">
        <div aria-hidden className="hero-grid absolute inset-0 opacity-40" />
        <div aria-hidden className="absolute -right-16 -top-24 h-72 w-72 rounded-full bg-white/15 blur-3xl" />
        <div className="relative">
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-white/70">{today}</p>
          <h1 className="font-display mt-2 text-[2.1rem] leading-tight sm:text-[2.5rem]">{greeting()}{first ? `, ${first}` : ""}</h1>
          <p className="mt-2 max-w-xl text-[0.95rem] text-white/80">
            You are signed in to <b className="font-semibold text-white">{me?.tenant_name}</b>
            {me?.roles.length ? <> as {me.roles.join(", ")}</> : null}.
          </p>
          {shortcuts.length > 0 && (
            <div className="mt-6 flex flex-wrap gap-2">
              {shortcuts.slice(0, 3).map((n) => (
                <Link key={n.to} to={n.to} className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3.5 py-1.5 text-sm font-medium text-white ring-1 ring-white/25 backdrop-blur transition hover:bg-white/25">
                  <n.icon className="h-4 w-4" /> {n.label}
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      {canView && (
        <div className="space-y-8">
          {status.isPending && <Spinner />}
          {status.error && <Alert>{status.error.message}</Alert>}
          {status.data && (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Stat icon={Building2} label="Accounts" value={String(status.data.tenants)} note="Platform, partners and resellers" to="/network" />
                <Stat icon={Users} label="Users" value={String(status.data.users)} note="People who can sign in" to="/users" />
                <Stat icon={Database} label="Database" value={`MySQL ${status.data.database_version.split("-")[0]}`} note="Connected and healthy" to="/settings/database" />
              </div>

              <section>
                <SectionTitle icon={Boxes} title="Modules" note={`${status.data.modules.filter((m) => m.enabled).length} of ${status.data.modules.length} switched on`} />
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                  {status.data.modules.map((m) => (
                    <div key={m.key} className={cx("shadow-card group rounded-2xl border bg-white p-4 transition", m.enabled ? "border-slate-200/80 hover:-translate-y-0.5" : "border-dashed border-slate-200 bg-white/60")}>
                      <div className="flex items-start justify-between gap-3">
                        <p className="font-medium text-slate-900">{m.name}</p>
                        {m.enabled
                          ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[0.7rem] font-semibold text-emerald-700 ring-1 ring-emerald-200/70"><CircleCheck className="h-3 w-3" />On</span>
                          : <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[0.7rem] font-semibold text-slate-500"><Clock className="h-3 w-3" />Later</span>}
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-slate-500">{m.description}</p>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {shortcuts.length > 0 && (
        <section className="mt-8">
          <SectionTitle icon={ArrowUpRight} title="Jump back in" />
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

function Stat({ icon: Icon, label, value, note, to }: { icon: LucideIcon; label: string; value: string; note: string; to: string }) {
  return (
    <Link to={to} className="shadow-card group relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-5 transition hover:-translate-y-0.5 hover:border-slate-300">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{label}</p>
        <span className="brand-tile-soft flex h-9 w-9 items-center justify-center rounded-xl"><Icon className="h-[18px] w-[18px]" /></span>
      </div>
      <p className="font-display mt-3 text-[1.9rem] leading-none text-slate-900">{value}</p>
      <p className="mt-2 text-xs text-slate-500">{note}</p>
    </Link>
  );
}
