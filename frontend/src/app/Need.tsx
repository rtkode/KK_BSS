import { ShieldOff } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMe } from "@/app/queries";
import { useNav } from "@/app/nav";
import { useT } from "@/i18n";

/** Shows the page only to users who may open it: holding any of `any` (all of them can be
 *  left out), and on the platform's own account when `platform` is set. The server checks
 *  the same rights on every call; this stops a typed or old address from opening a screen
 *  that can only fail. */
export function Need({ any, platform, children }: { any?: string[]; platform?: boolean; children: ReactNode }) {
  const me = useMe().data;
  if (!me) return null;
  const ok = (!any || any.some((p) => me.permissions.includes(p))) && (!platform || me.tenant_type === "platform");
  return ok ? <>{children}</> : <NoAccessPage />;
}

export function NoAccessPage() {
  const t = useT();
  return (
    <div className="shadow-card mx-auto mt-6 max-w-xl rounded-3xl border border-slate-200/80 bg-white p-10 text-center">
      <span className="brand-tile mx-auto flex h-14 w-14 items-center justify-center rounded-2xl text-white"><ShieldOff className="h-7 w-7" /></span>
      <h1 className="font-display mt-5 text-2xl text-slate-900">{t("noAccess.title")}</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-500">{t("noAccess.body")}</p>
      <Link to="/" className="mt-6 inline-block text-sm font-medium text-brand-ink hover:underline">{t("comingSoon.back")}</Link>
    </div>
  );
}

const under = (route: string, pathname: string) => pathname === route || pathname.startsWith(`${route}/`);

/** True when a screen switched off for this person (by a role or an account above) covers the
 *  address, and no screen they can open covers it more closely (/catalogues off leaves
 *  /catalogues/plans open when that screen is on). */
export function useScreenHidden(pathname: string): boolean {
  const me = useMe().data;
  const nav = useNav();
  const hidden = me?.hidden_screens ?? [];
  const off = hidden.filter((r) => under(r, pathname)).sort((a, b) => b.length - a.length)[0];
  if (!off) return false;
  return !nav.pages.some(({ item }) => item.to !== "/" && item.to.length > off.length && under(item.to, pathname));
}

/** Shows "no access" instead of a screen that is switched off for this person. */
export function ScreenGate({ pathname, children }: { pathname: string; children: ReactNode }) {
  return useScreenHidden(pathname) ? <NoAccessPage /> : <>{children}</>;
}
