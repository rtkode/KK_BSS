import { useMutation, useQueryClient } from "@tanstack/react-query";
import { NavLink, Outlet } from "react-router-dom";
import { api, call, setCsrfToken } from "@/api/client";
import { cx } from "@/ui";
import { BrandMark, useApplyBranding } from "./BrandingProvider";
import { useCurrentBranding, useMe } from "./queries";

type NavItem = { to: string; label: string; permission?: string; group?: "Settings" };

// Menu entries appear only when the user holds the permission. More arrive with each module.
const NAV: NavItem[] = [
  { to: "/", label: "Dashboard" },
  { to: "/network", label: "Partner network", permission: "tenants.view" },
  { to: "/users", label: "Users", permission: "users.view" },
  { to: "/roles", label: "Roles", permission: "roles.manage" },
  { to: "/api-keys", label: "API access", permission: "api.credentials.view" },
  { to: "/audit", label: "Audit log", permission: "audit.view" },
  { to: "/settings/branding", label: "Branding", permission: "branding.view", group: "Settings" },
  { to: "/settings/mail", label: "Email", permission: "mail.manage", group: "Settings" },
  { to: "/settings/database", label: "Database server", permission: "platform.settings.manage", group: "Settings" },
];

export function AdminLayout() {
  const { data: me } = useMe();
  const { data: branding } = useCurrentBranding();
  useApplyBranding(branding);
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/logout")),
    onSettled: () => {
      setCsrfToken(null);
      qc.clear();
      // A full reload drops every cached screen and re-applies the sign-in page branding.
      window.location.replace("/login");
    },
  });
  const perms = new Set(me?.permissions ?? []);

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-slate-200 bg-slate-100/70">
        <div className="px-5 py-5"><BrandMark branding={branding} /></div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3">
          {NAV.filter((n) => !n.permission || perms.has(n.permission)).map((n, i, shown) => (
            <div key={n.to}>
            {n.group && shown[i - 1]?.group !== n.group && (
              <p className="px-3 pb-1.5 pt-5 text-[0.7rem] font-semibold uppercase tracking-wider text-slate-400">{n.group}</p>
            )}
            <NavLink to={n.to} end={n.to === "/"}
              className={({ isActive }) => cx(
                "block rounded-lg px-3 py-2 text-sm font-medium transition",
                isActive ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-600 hover:bg-white/60 hover:text-slate-900",
              )}>
              {n.label}
            </NavLink>
            </div>
          ))}
        </nav>
        <div className="border-t border-slate-200 p-4 text-sm">
          <p className="truncate font-medium text-slate-800">{me?.full_name}</p>
          <p className="truncate text-xs text-slate-500">{me?.email}</p>
          <p className="truncate text-xs text-slate-400">{me?.tenant_name}</p>
          <button className="mt-3 text-xs font-medium text-slate-600 hover:text-slate-900" onClick={() => logout.mutate()}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 overflow-x-hidden">
        <div className="mx-auto max-w-5xl px-10 py-10"><Outlet /></div>
      </main>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="font-display text-[1.9rem] leading-tight tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}
