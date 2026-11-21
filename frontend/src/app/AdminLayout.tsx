import { useMutation, useQueryClient } from "@tanstack/react-query";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { api, call, setCsrfToken } from "@/api/client";
import { cx } from "@/ui";
import { BrandMark } from "./BrandingProvider";
import { keys, useMe, usePublicBranding } from "./queries";

type NavItem = { to: string; label: string; permission?: string };

// Menu entries appear only when the user holds the permission. More arrive with each module.
const NAV: NavItem[] = [
  { to: "/", label: "Dashboard" },
  { to: "/settings/branding", label: "Branding", permission: "branding.view" },
  { to: "/audit", label: "Audit log", permission: "audit.view" },
];

export function AdminLayout() {
  const { data: me } = useMe();
  const { data: branding } = usePublicBranding(true);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const logout = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/logout")),
    onSettled: () => {
      setCsrfToken(null);
      qc.setQueryData(keys.me, null);
      navigate("/login", { replace: true });
    },
  });
  const perms = new Set(me?.permissions ?? []);

  return (
    <div className="flex min-h-screen">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="px-5 py-5"><BrandMark branding={branding} /></div>
        <nav className="flex-1 space-y-1 px-3">
          {NAV.filter((n) => !n.permission || perms.has(n.permission)).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === "/"}
              className={({ isActive }) => cx(
                "block rounded-lg px-3 py-2 text-sm font-medium",
                isActive ? "bg-brand/10 text-brand" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
              )}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-slate-200 p-4 text-sm">
          <p className="truncate font-medium text-slate-800">{me?.full_name}</p>
          <p className="truncate text-xs text-slate-500">{me?.email}</p>
          <button className="mt-3 text-xs font-medium text-slate-600 hover:text-slate-900" onClick={() => logout.mutate()}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 overflow-x-hidden">
        <div className="mx-auto max-w-5xl px-8 py-8"><Outlet /></div>
      </main>
    </div>
  );
}

export function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
    </div>
  );
}
