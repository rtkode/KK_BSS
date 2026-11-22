import { Hammer } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useNav } from "@/app/nav";
import { useT } from "@/i18n";

/** A menu item can point at a screen that isn't built yet; it lands here instead of nowhere. */
export function ComingSoonPage() {
  const t = useT();
  const { pathname } = useLocation();
  const here = useNav().find(pathname);
  const exact = here && here.item.to === pathname;
  return (
    <div className="shadow-card mx-auto mt-6 max-w-xl rounded-3xl border border-slate-200/80 bg-white p-10 text-center">
      <span className="brand-tile mx-auto flex h-14 w-14 items-center justify-center rounded-2xl text-white"><Hammer className="h-7 w-7" /></span>
      <h1 className="font-display mt-5 text-2xl text-slate-900">{exact ? t("comingSoon.onItsWay", { page: here.item.label }) : t("comingSoon.notYet")}</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-500">
        {exact ? <>{t("comingSoon.linksTo")} <code className="text-slate-700">{pathname}</code>{t("comingSoon.notBuilt")}</>
          : <>{t("comingSoon.nothingAt")} <code className="text-slate-700">{pathname}</code>.</>}
      </p>
      <Link to="/" className="mt-6 inline-block text-sm font-medium text-brand-ink hover:underline">{t("comingSoon.back")}</Link>
    </div>
  );
}
